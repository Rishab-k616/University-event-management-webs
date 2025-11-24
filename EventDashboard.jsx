import React, { useState, useEffect, useMemo } from 'react';
import { initializeApp } from 'firebase/app';
import { 
    getAuth, 
    signInAnonymously, 
    signInWithCustomToken, 
    onAuthStateChanged 
} from 'firebase/auth';
import { 
    getFirestore, 
    collection, 
    query, 
    onSnapshot, 
    addDoc, 
    Timestamp,
    setLogLevel
} from 'firebase/firestore';
import { Calendar, Plus, Clock, MapPin, User, Loader } from 'lucide-react';

// --- Global Variable Handling ---
// IMPORTANT: These variables are provided by the hosting environment.
const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-event-app';
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : {};
const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;

// Utility function for exponential backoff (retry API calls)
const withRetry = async (fn, maxRetries = 3) => {
    for (let i = 0; i < maxRetries; i++) {
        try {
            return await fn();
        } catch (error) {
            if (i === maxRetries - 1) throw error;
            const delay = Math.pow(2, i) * 1000;
            console.warn(`Retry attempt ${i + 1}/${maxRetries} failed. Retrying in ${delay / 1000}s...`, error);
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
};

// --- Component Definition ---
const App = () => {
    // --- State Management ---
    const [events, setEvents] = useState([]);
    const [loading, setLoading] = useState(true);
    const [db, setDb] = useState(null);
    const [auth, setAuth] = useState(null);
    const [userId, setUserId] = useState(null);
    const [isAuthReady, setIsAuthReady] = useState(false);
    const [newEvent, setNewEvent] = useState({
        title: '',
        date: '',
        time: '',
        location: '',
        description: '',
    });
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [message, setMessage] = useState('');
    
    // Set Firestore log level for debugging (optional)
    useEffect(() => {
        setLogLevel('debug');
    }, []);

    // --- Firebase Initialization and Authentication ---
    useEffect(() => {
        let app, firestore, firebaseAuth;
        
        try {
            app = initializeApp(firebaseConfig);
            firestore = getFirestore(app);
            firebaseAuth = getAuth(app);

            setDb(firestore);
            setAuth(firebaseAuth);

            const authenticate = async (authInstance) => {
                if (initialAuthToken) {
                    await withRetry(() => signInWithCustomToken(authInstance, initialAuthToken));
                } else {
                    await withRetry(() => signInAnonymously(authInstance));
                }
            };
            
            // Listen for auth state changes
            const unsubscribe = onAuthStateChanged(firebaseAuth, async (user) => {
                if (user) {
                    setUserId(user.uid);
                } else {
                    // Try to authenticate if not already signed in
                    try {
                        await authenticate(firebaseAuth);
                    } catch (error) {
                        console.error("Authentication failed:", error);
                        setUserId(crypto.randomUUID()); // Fallback to a random ID if auth fails
                    }
                }
                setIsAuthReady(true);
            });
            
            // Clean up the listener on component unmount
            return () => unsubscribe();
        } catch (error) {
            console.error("Firebase initialization failed:", error);
            setLoading(false);
            setUserId(crypto.randomUUID()); // Ensure a userId is always set for non-authenticated use
            setIsAuthReady(true);
        }
    }, []);

    // --- Real-time Data Fetching (onSnapshot) ---
    useEffect(() => {
        if (!db || !isAuthReady) return;
        
        // Define the public collection path
        const eventsCollectionPath = `/artifacts/${appId}/public/data/events`;
        const eventsRef = collection(db, eventsCollectionPath);
        const eventsQuery = query(eventsRef);

        // Listen for real-time updates
        const unsubscribe = onSnapshot(eventsQuery, (snapshot) => {
            const fetchedEvents = snapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data(),
            }));
            setEvents(fetchedEvents);
            setLoading(false);
        }, (error) => {
            console.error("Failed to fetch events:", error);
            setMessage('Error fetching events. Check console for details.');
            setLoading(false);
        });

        // Cleanup listener
        return () => unsubscribe();
    }, [db, isAuthReady]);

    // --- Event Categorization Logic ---
    const isUpcoming = (dateString, timeString) => {
        // Combines date and time into a single Date object for comparison
        try {
            const eventDateTime = new Date(`${dateString}T${timeString}:00`);
            return eventDateTime.getTime() > new Date().getTime();
        } catch (e) {
            // Handle invalid date/time formats gracefully
            return false;
        }
    };

    const sortedEvents = useMemo(() => {
        // Sort events by date and time
        return [...events].sort((a, b) => {
            const dateA = new Date(`${a.date}T${a.time}:00`).getTime();
            const dateB = new Date(`${b.date}T${b.time}:00`).getTime();
            return dateA - dateB;
        });
    }, [events]);

    const categorizedEvents = useMemo(() => {
        const upcoming = [];
        const other = [];

        sortedEvents.forEach(event => {
            if (isUpcoming(event.date, event.time)) {
                upcoming.push(event);
            } else {
                other.push(event);
            }
        });

        return { upcoming, other };
    }, [sortedEvents]);

    // --- Form Handling ---
    const handleInputChange = (e) => {
        const { name, value } = e.target;
        setNewEvent(prev => ({ ...prev, [name]: value }));
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!db || !userId) {
            setMessage('Database not ready or user ID missing.');
            return;
        }
        if (!newEvent.title || !newEvent.date || !newEvent.time) {
            setMessage('Title, Date, and Time are required.');
            return;
        }

        setIsSubmitting(true);
        setMessage('');

        const eventData = {
            ...newEvent,
            createdAt: Timestamp.now(),
            organizerId: userId,
            // Ensure location and description have defaults if not provided
            location: newEvent.location || 'TBD',
            description: newEvent.description || 'No description provided.',
        };

        try {
            const eventsCollectionPath = `/artifacts/${appId}/public/data/events`;
            await withRetry(() => addDoc(collection(db, eventsCollectionPath), eventData));
            
            setMessage('Event added successfully!');
            setNewEvent({ title: '', date: '', time: '', location: '', description: '' });
        } catch (error) {
            console.error("Error adding document: ", error);
            setMessage('Failed to add event: ' + error.message);
        } finally {
            setIsSubmitting(false);
        }
    };
    
    // --- UI Helper Components ---

    const EventCard = ({ event }) => {
        const eventDate = new Date(`${event.date}T${event.time}:00`);
        const formattedDate = eventDate.toLocaleDateString('en-US', {
            weekday: 'short',
            year: 'numeric',
            month: 'short',
            day: 'numeric'
        });
        const formattedTime = eventDate.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        });

        const isPast = !isUpcoming(event.date, event.time);

        return (
            <div className={`p-5 rounded-xl shadow-lg transition duration-300 transform hover:scale-[1.02] 
                ${isPast ? 'bg-gray-100 text-gray-500 border-l-4 border-gray-400' : 'bg-white border-l-4 border-indigo-500 hover:shadow-xl'}`}>
                <h3 className={`text-xl font-bold mb-2 ${isPast ? 'text-gray-500' : 'text-indigo-700'}`}>{event.title}</h3>
                <p className={`text-sm mb-3 ${isPast ? 'text-gray-400 italic' : 'text-gray-500'}`}>{isPast ? '(Happened)' : 'Upcoming!'}</p>

                <div className="space-y-2 text-sm">
                    <div className="flex items-center">
                        <Calendar className="w-4 h-4 text-indigo-400 mr-2 flex-shrink-0" />
                        <span className="font-medium text-gray-600">{formattedDate}</span>
                    </div>
                    <div className="flex items-center">
                        <Clock className="w-4 h-4 text-indigo-400 mr-2 flex-shrink-0" />
                        <span className="text-gray-600">{formattedTime}</span>
                    </div>
                    <div className="flex items-center">
                        <MapPin className="w-4 h-4 text-indigo-400 mr-2 flex-shrink-0" />
                        <span className="text-gray-600 truncate">{event.location}</span>
                    </div>
                    <p className={`pt-2 border-t border-gray-200 mt-2 text-gray-700 ${isPast ? 'text-gray-500' : ''}`}>{event.description}</p>
                </div>
            </div>
        );
    };


    // --- Main Render ---
    return (
        <div className="min-h-screen bg-gray-50 font-sans p-4 md:p-8">
            <script src="https://cdn.tailwindcss.com"></script>
            <style>
                {`
                @import url('https://fonts.googleapis.com/css2?family=Inter:wght@100..900&display=swap');
                .font-sans { font-family: 'Inter', sans-serif; }
                /* Custom scrollbar for better look */
                .event-list::-webkit-scrollbar { width: 8px; }
                .event-list::-webkit-scrollbar-thumb { background-color: #6366f1; border-radius: 4px; }
                .event-list::-webkit-scrollbar-track { background-color: #e5e7eb; }
                `}
            </style>
            
            <header className="mb-8 border-b pb-4">
                <h1 className="text-4xl font-extrabold text-indigo-800 tracking-tight">
                    GU Event Dashboard
                </h1>
            </header>

            {loading ? (
                <div className="flex justify-center items-center h-64">
                    <Loader className="w-8 h-8 text-indigo-500 animate-spin mr-2" />
                    <p className="text-lg text-indigo-500">Loading events and connecting to campus network...</p>
                </div>
            ) : (
                <main className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                    {/* Event Form Column (lg:col-span-1) */}
                    <section className="lg:col-span-1 bg-white p-6 rounded-xl shadow-2xl h-fit sticky top-4">
                        <h2 className="text-2xl font-bold text-indigo-700 mb-4 flex items-center">
                            <Plus className="w-5 h-5 mr-2" />
                            Schedule New Event
                        </h2>
                        {message && (
                            <div className={`p-3 mb-4 text-sm font-medium rounded-lg ${message.includes('Error') || message.includes('Failed') ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                                {message}
                            </div>
                        )}
                        <form onSubmit={handleSubmit} className="space-y-4">
                            <div>
                                <label htmlFor="title" className="block text-sm font-medium text-gray-700">Title*</label>
                                <input
                                    type="text"
                                    id="title"
                                    name="title"
                                    value={newEvent.title}
                                    onChange={handleInputChange}
                                    className="mt-1 block w-full rounded-md border-gray-300 shadow-sm p-3 border focus:border-indigo-500 focus:ring-indigo-500"
                                    placeholder="e.g., Annual Tech Fest"
                                    required
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label htmlFor="date" className="block text-sm font-medium text-gray-700">Date*</label>
                                    <input
                                        type="date"
                                        id="date"
                                        name="date"
                                        value={newEvent.date}
                                        onChange={handleInputChange}
                                        className="mt-1 block w-full rounded-md border-gray-300 shadow-sm p-3 border focus:border-indigo-500 focus:ring-indigo-500"
                                        required
                                    />
                                </div>
                                <div>
                                    <label htmlFor="time" className="block text-sm font-medium text-gray-700">Time*</label>
                                    <input
                                        type="time"
                                        id="time"
                                        name="time"
                                        value={newEvent.time}
                                        onChange={handleInputChange}
                                        className="mt-1 block w-full rounded-md border-gray-300 shadow-sm p-3 border focus:border-indigo-500 focus:ring-indigo-500"
                                        required
                                    />
                                </div>
                            </div>
                            <div>
                                <label htmlFor="location" className="block text-sm font-medium text-gray-700">Location</label>
                                <input
                                    type="text"
                                    id="location"
                                    name="location"
                                    value={newEvent.location}
                                    onChange={handleInputChange}
                                    className="mt-1 block w-full rounded-md border-gray-300 shadow-sm p-3 border focus:border-indigo-500 focus:ring-indigo-500"
                                    placeholder="e.g., Auditorium Hall B"
                                />
                            </div>
                            <div>
                                <label htmlFor="description" className="block text-sm font-medium text-gray-700">Description</label>
                                <textarea
                                    id="description"
                                    name="description"
                                    rows="3"
                                    value={newEvent.description}
                                    onChange={handleInputChange}
                                    className="mt-1 block w-full rounded-md border-gray-300 shadow-sm p-3 border focus:border-indigo-500 focus:ring-indigo-500"
                                    placeholder="Brief details about the event"
                                ></textarea>
                            </div>
                            <button
                                type="submit"
                                disabled={isSubmitting || !isAuthReady || !db}
                                className="w-full flex justify-center py-3 px-4 border border-transparent rounded-lg shadow-sm text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed transition duration-150"
                            >
                                {isSubmitting ? (
                                    <Loader className="w-5 h-5 mr-2 animate-spin" />
                                ) : (
                                    <Plus className="w-5 h-5 mr-2" />
                                )}
                                {isSubmitting ? 'Adding Event...' : 'Add Event to Campus Calendar'}
                            </button>
                            {!isAuthReady && <p className="text-center text-xs text-red-500">Connecting to Firebase...</p>}
                        </form>
                    </section>

                    {/* Event List Columns (lg:col-span-2) */}
                    <div className="lg:col-span-2 space-y-8">
                        
                        {/* 1. Upcoming Events */}
                        <section>
                            <h2 className="text-3xl font-extrabold text-indigo-600 mb-4 border-b pb-2 flex items-center">
                                <Calendar className="w-6 h-6 mr-2" />
                                Upcoming Events ({categorizedEvents.upcoming.length})
                            </h2>
                            <div className="event-list grid grid-cols-1 md:grid-cols-2 gap-6 max-h-[60vh] overflow-y-auto pr-2">
                                {categorizedEvents.upcoming.length > 0 ? (
                                    categorizedEvents.upcoming.map(event => (
                                        <EventCard key={event.id} event={event} />
                                    ))
                                ) : (
                                    <div className="md:col-span-2 text-center py-10 bg-white rounded-xl shadow-inner text-gray-500">
                                        No upcoming events scheduled yet. Be the first to add one!
                                    </div>
                                )}
                            </div>
                        </section>

                        {/* 2. Other Events (Past/Today) */}
                        <section>
                            <h2 className="text-3xl font-extrabold text-gray-700 mb-4 border-b pb-2 flex items-center">
                                <Clock className="w-6 h-6 mr-2 text-gray-500" />
                                Past & Ongoing Events ({categorizedEvents.other.length})
                            </h2>
                            <div className="event-list grid grid-cols-1 md:grid-cols-2 gap-6 max-h-[60vh] overflow-y-auto pr-2">
                                {categorizedEvents.other.length > 0 ? (
                                    categorizedEvents.other.map(event => (
                                        <EventCard key={event.id} event={event} />
                                    ))
                                ) : (
                                    <div className="md:col-span-2 text-center py-10 bg-white rounded-xl shadow-inner text-gray-500">
                                        No past events found.
                                    </div>
                                )}
                            </div>
                        </section>
                    </div>
                </main>
            )}
        </div>
    );
};

export default App;
